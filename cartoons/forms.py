import requests
import logging
from django import forms
from django.contrib.auth.forms import UserCreationForm
from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from . import ratelimit

logger = logging.getLogger(__name__)


class CustomUserCreationForm(UserCreationForm):
    email = forms.EmailField(required=True, label='Email',
                             widget=forms.EmailInput(attrs={'class': 'form-con\
trol'}))
    agree_to_terms = forms.BooleanField(
        required=True,
        label='Я согласен с условиями обработки персональных данных',
        error_messages={
            'required': (
                'Необходимо согласиться с условиями обработки '
                'персональных данных.'
            ),
        },
    )

    class Meta:
        model = User
        fields = ('username', 'email', 'password1', 'password2')

    def clean_username(self):
        username = self.cleaned_data.get('username', '')
        if len(username) > 15:
            raise ValidationError(
                'C-key не может быть длиннее 15 символов.')
        return username

    def clean_email(self):
        email = self.cleaned_data.get('email')

        # Проверка на дубликат в базе
        if User.objects.filter(email=email).exists():
            raise ValidationError('Пользователь с таким email уже существует.')

        if self.request is not None:
            limited = ratelimit.hit(self.request, "register")
            if limited:
                raise ValidationError(limited)

        # Проверка через внешний сервис (упомянут в политике
        # конфиденциальности, раздел 3). Адрес - через params: requests
        # сам экранирует его в ссылке, иначе "&" или "#" в адресе меняли бы
        # запрос.
        try:
            response = requests.get(
                'https://rapid-email-verifier.fly.dev/api/validate',
                params={'email': email}, timeout=5)
            response.raise_for_status()
            data = response.json()
        except (requests.exceptions.RequestException, ValueError):
            # Сервис недоступен или ответил не JSON - пропускаем проверку.
            # В лог - только домен: адрес целиком - персональные данные.
            logger.warning('Email verification API failed for domain %s',
                           email.rsplit('@', 1)[-1])
            return email
        if not isinstance(data, dict):
            return email

        # Анализ результата API
        status = data.get('status')
        if status == 'INVALID_FORMAT':
            raise ValidationError('Некорректный формат email.')
        elif status == 'INVALID_DOMAIN':
            raise ValidationError('Указанный домен не принимает почту.')
        elif status == 'DISPOSABLE':
            raise ValidationError('Одноразовые email-адреса не разрешены.')
        elif status == 'INVALID':
            raise ValidationError('Указанный email не существует.')

        return email

    def __init__(self, *args, request=None, **kwargs):
        self.request = request
        super().__init__(*args, **kwargs)
        self.fields['username'].widget.attrs.update(
            {'class': 'form-control', 'maxlength': 15})
        self.fields['password1'].widget.attrs.update({'class': 'form-control'})
        self.fields['password2'].widget.attrs.update({'class': 'form-control'})
        self.fields['username'].label = 'C-key'
        self.fields['username'].help_text = (
            'Используется для входа на сайт и в ссылке на профиль. '
            'Обязательное поле. Не более 15 символов. Только буквы, '
            'цифры и символы @/./+/-/_.'
        )
        self.fields['password1'].help_text = 'Пароль должен содержать минимум \
8 символов и не может быть слишком простым или состоять только из цифр.'
        self.fields['password2'].help_text = 'Введите тот же пароль для подтве\
рждения.'
        self.fields['agree_to_terms'].widget.attrs.update(
            {'class': 'form-check-input'})
